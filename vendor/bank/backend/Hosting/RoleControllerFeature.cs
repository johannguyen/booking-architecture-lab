using System.Reflection;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;

internal sealed class RoleControllerFeature(Type allowedController) : IApplicationFeatureProvider<ControllerFeature>
{
    public void PopulateFeature(IEnumerable<ApplicationPart> parts, ControllerFeature feature)
    {
        foreach (TypeInfo item in feature.Controllers.ToArray())
            if (item.AsType() != allowedController) feature.Controllers.Remove(item);
    }
}
